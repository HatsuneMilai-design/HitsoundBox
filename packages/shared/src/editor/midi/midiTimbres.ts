import type { InstrumentSample } from '../../workshop/instrumentCatalog';
import type { InstrumentPackId } from '../../workshop/instrumentSources';
import {
  CUSTOM_SAMPLE_ID_RE,
  isBuiltinMidiTimbre,
  type BuiltinMidiTimbreId,
  type MidiCustomSample,
  type MidiTimbreId,
} from './midiTrack';

export const CUSTOM_MIDI_SAMPLE_URL_PREFIX = 'hsb-custom-midi://';

export function customMidiSampleUrl(id: string): string {
  return `${CUSTOM_MIDI_SAMPLE_URL_PREFIX}${id}`;
}

export function parseCustomMidiSampleUrl(url: string): string | null {
  if (!url.startsWith(CUSTOM_MIDI_SAMPLE_URL_PREFIX)) return null;
  const id = url.slice(CUSTOM_MIDI_SAMPLE_URL_PREFIX.length);
  return CUSTOM_SAMPLE_ID_RE.test(id) ? id : null;
}

export type TimbreLayer = 'soft' | 'hard' | 'single';

export interface TimbreSample {
  key: string;
  url: string;
  rootNote: number;
  layer: TimbreLayer;
}

export interface PickedTimbreSample {
  sample: TimbreSample;
  ratio: number;
}

export interface MidiTimbreCatalogItem {
  id: BuiltinMidiTimbreId;
  name: string;
  shortLabel: string;
  sourceName: string;
  license: 'CC0-1.0';
  builtIn: boolean;
  packId: InstrumentPackId | null;
  approxSizeMb: number;
}

export interface MidiTimbreDownloadState {
  id: BuiltinMidiTimbreId;
  builtIn: boolean;
  installed: boolean;
  downloading: boolean;
  progress: number;
  fileCount: number;
  totalBytes: number;
  dirPath?: string;
  error: string | null;
}

export interface MidiTimbreManifestSample {
  file: string;
  rootNote: number;
  layer: TimbreLayer;
  bytes: number;
  sha256: string;
}

export interface MidiTimbreManifest {
  version: 1;
  id: BuiltinMidiTimbreId;
  license: 'CC0-1.0';
  samples: MidiTimbreManifestSample[];
}

export const MIDI_TIMBRE_CATALOG: readonly MidiTimbreCatalogItem[] = [
  {
    id: 'piano',
    name: '基础钢琴',
    shortLabel: '基础钢琴',
    sourceName: 'FreePats KW 立式钢琴',
    license: 'CC0-1.0',
    builtIn: true,
    packId: null,
    approxSizeMb: 1.0,
  },
  {
    id: 'acoustic-guitar',
    name: '木吉他',
    shortLabel: '木吉他',
    sourceName: 'FreePats 西班牙古典吉他',
    license: 'CC0-1.0',
    builtIn: false,
    packId: 'classical-guitar',
    approxSizeMb: 6.0,
  },
  {
    id: 'electric-guitar',
    name: '电吉他',
    shortLabel: '电吉他',
    sourceName: 'Karoryfer Black & Green 电吉他',
    license: 'CC0-1.0',
    builtIn: false,
    packId: 'black-green-guitars',
    approxSizeMb: 6.7,
  },
  {
    id: 'violin',
    name: '小提琴',
    shortLabel: '小提琴',
    sourceName: 'VSCO 独奏小提琴',
    license: 'CC0-1.0',
    builtIn: false,
    packId: 'vsco-violin',
    approxSizeMb: 20.1,
  },
] as const;

export function getMidiTimbreCatalogItem(id: MidiTimbreId): MidiTimbreCatalogItem {
  if (!isBuiltinMidiTimbre(id)) return MIDI_TIMBRE_CATALOG[0];
  return MIDI_TIMBRE_CATALOG.find((item) => item.id === id) ?? MIDI_TIMBRE_CATALOG[0];
}

export function getMidiTimbreDisplayName(
  timbre: MidiTimbreId,
  customSample?: MidiCustomSample | null,
): string {
  if (timbre === 'custom') {
    return customSample?.name ? `自定义 · ${customSample.name}` : '自定义音色';
  }
  return getMidiTimbreCatalogItem(timbre).name;
}

export function createInitialTimbreStates(): Record<BuiltinMidiTimbreId, MidiTimbreDownloadState> {
  return {
    piano: {
      id: 'piano',
      builtIn: true,
      installed: true,
      downloading: false,
      progress: 1,
      fileCount: 0,
      totalBytes: 0,
      error: null,
    },
    'acoustic-guitar': {
      id: 'acoustic-guitar',
      builtIn: false,
      installed: false,
      downloading: false,
      progress: 0,
      fileCount: 0,
      totalBytes: 0,
      error: null,
    },
    'electric-guitar': {
      id: 'electric-guitar',
      builtIn: false,
      installed: false,
      downloading: false,
      progress: 0,
      fileCount: 0,
      totalBytes: 0,
      error: null,
    },
    violin: {
      id: 'violin',
      builtIn: false,
      installed: false,
      downloading: false,
      progress: 0,
      fileCount: 0,
      totalBytes: 0,
      error: null,
    },
  };
}

/** Compute playback rate ratio matching workshop pitch math. */
export const pitchRatio = (note: number, root: number, tune = 0, fine = 0): number =>
  2 ** ((note - root + tune + fine / 100) / 12);

/**
 * Pick the closest timbre sample for target MIDI pitch and velocity.
 * Prefers hard layer for velocity >= 0.6 and soft layer otherwise,
 * breaking equal root distances toward the lower rootNote.
 */
export function pickSample(
  samples: readonly TimbreSample[],
  pitch: number,
  velocity: number,
): PickedTimbreSample | null {
  if (samples.length === 0) return null;
  const preferredLayer: TimbreLayer = velocity >= 0.6 ? 'hard' : 'soft';
  const layerMatches = samples.filter((s) => s.layer === preferredLayer);
  const pool = layerMatches.length > 0 ? layerMatches : samples;

  let best = pool[0];
  let bestDist = Math.abs(best.rootNote - pitch);
  for (let i = 1; i < pool.length; i++) {
    const candidate = pool[i];
    const dist = Math.abs(candidate.rootNote - pitch);
    if (dist < bestDist || (dist === bestDist && candidate.rootNote < best.rootNote)) {
      best = candidate;
      bestDist = dist;
    }
  }
  return {
    sample: best,
    ratio: pitchRatio(pitch, best.rootNote),
  };
}

function pickSpacedByRoot(list: readonly InstrumentSample[], minStepSemitones: number): InstrumentSample[] {
  const byRoot = new Map<number, InstrumentSample>();
  for (const s of list) {
    if (!byRoot.has(s.rootNote)) {
      byRoot.set(s.rootNote, s);
    }
  }
  const roots = [...byRoot.keys()].sort((a, b) => a - b);
  const out: InstrumentSample[] = [];
  let last = -999;
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i];
    if (r - last >= minStepSemitones || i === roots.length - 1) {
      out.push(byRoot.get(r)!);
      last = r;
    }
  }
  return out;
}

/** Curate a compact multi-sampled pitch set (every 4 semitones) for downloadable CC0 instrument packs. */
export function curatePackSamples(
  packId: InstrumentPackId,
  samples: readonly InstrumentSample[],
): InstrumentSample[] {
  switch (packId) {
    case 'classical-guitar':
      return pickSpacedByRoot(
        samples.filter((s) => s.category === '尼龙弦拨奏'),
        4,
      );
    case 'black-green-guitars':
      return pickSpacedByRoot(
        samples.filter(
          (s) => s.category === 'Black · 拨弦' && s.velocity === 127 && (s.roundRobin === 1 || s.roundRobin === null),
        ),
        4,
      );
    case 'vsco-violin':
      return pickSpacedByRoot(
        samples.filter((s) => s.category === '独奏 · 长弓颤音' && (s.roundRobin === 1 || s.roundRobin === null)),
        4,
      );
    case 'upright-kw':
    default:
      return pickSpacedByRoot(
        samples.filter((s) => s.category === '强奏'),
        6,
      );
  }
}
