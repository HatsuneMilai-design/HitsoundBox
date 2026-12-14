export type MidiMixPresetId =
  | 'raw'
  | 'natural-blend'
  | 'felt-piano'
  | 'warm-ambient'
  | 'lofi-tape'
  | 'bright-pop'
  | 'custom';

export interface MidiSynthMix {
  preset: MidiMixPresetId;
  bypass: boolean;
  /** Envelope attack soften in ms (0..80). */
  attackMs: number;
  /** Envelope release tail in ms (80..1200). */
  releaseMs: number;
  /** Low-pass cutoff frequency in Hz (800..20000). */
  brightnessHz: number;
  /** High-pass cutoff frequency in Hz (20..300). */
  highPassHz: number;
  /** Warmth / presence tilt EQ in dB (-6..+6). */
  warmthDb: number;
  /** Reverb wet mix ratio (0..1). */
  reverbMix: number;
  /** Reverb RT60-like decay time in seconds (0.4..3.2). */
  reverbDecay: number;
  /** Gentle glue compression amount (0..1). */
  glueComp: number;
  /** Mid/Side stereo width multiplier (0..1.5). */
  stereoWidth: number;
  /** Stereo pan (-1 left .. 0 center .. +1 right). */
  pan: number;
  /** Channel output gain in dB (-18..+6). */
  gainDb: number;
}

export type MidiMixNumericParamKey = Exclude<keyof MidiSynthMix, 'preset' | 'bypass'>;

export interface MidiMixParamBounds {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export const MIDI_MIX_PARAM_BOUNDS: Record<MidiMixNumericParamKey, MidiMixParamBounds> = {
  attackMs: { min: 0, max: 80, step: 1 },
  releaseMs: { min: 80, max: 1200, step: 10 },
  brightnessHz: { min: 800, max: 20000, step: 10 },
  highPassHz: { min: 20, max: 300, step: 5 },
  warmthDb: { min: -6, max: 6, step: 0.2 },
  reverbMix: { min: 0, max: 1, step: 0.01 },
  reverbDecay: { min: 0.4, max: 3.2, step: 0.1 },
  glueComp: { min: 0, max: 1, step: 0.01 },
  stereoWidth: { min: 0, max: 1.5, step: 0.01 },
  pan: { min: -1, max: 1, step: 0.02 },
  gainDb: { min: -18, max: 6, step: 0.5 },
};

export interface MidiMixPresetMeta {
  id: Exclude<MidiMixPresetId, 'custom'>;
  label: string;
  hint: string;
  mix: MidiSynthMix;
}

export const RAW_MIDI_MIX: MidiSynthMix = {
  preset: 'raw',
  bypass: false,
  attackMs: 0,
  releaseMs: 80,
  brightnessHz: 20000,
  highPassHz: 20,
  warmthDb: 0,
  reverbMix: 0,
  reverbDecay: 1.0,
  glueComp: 0,
  stereoWidth: 1,
  pan: 0,
  gainDb: 0,
};

export const MIDI_MIX_PRESETS: Record<Exclude<MidiMixPresetId, 'custom'>, MidiSynthMix> = {
  'natural-blend': {
    preset: 'natural-blend',
    bypass: false,
    attackMs: 8,
    releaseMs: 240,
    brightnessHz: 8500,
    highPassHz: 70,
    warmthDb: 1.2,
    reverbMix: 0.18,
    reverbDecay: 1.2,
    glueComp: 0.25,
    stereoWidth: 1.05,
    pan: 0,
    gainDb: 0,
  },
  'felt-piano': {
    preset: 'felt-piano',
    bypass: false,
    attackMs: 24,
    releaseMs: 420,
    brightnessHz: 3600,
    highPassHz: 65,
    warmthDb: 2.5,
    reverbMix: 0.28,
    reverbDecay: 1.6,
    glueComp: 0.35,
    stereoWidth: 0.95,
    pan: 0,
    gainDb: 0,
  },
  'warm-ambient': {
    preset: 'warm-ambient',
    bypass: false,
    attackMs: 32,
    releaseMs: 700,
    brightnessHz: 5200,
    highPassHz: 80,
    warmthDb: 2.0,
    reverbMix: 0.48,
    reverbDecay: 2.4,
    glueComp: 0.3,
    stereoWidth: 1.25,
    pan: 0,
    gainDb: 0,
  },
  'lofi-tape': {
    preset: 'lofi-tape',
    bypass: false,
    attackMs: 14,
    releaseMs: 220,
    brightnessHz: 2400,
    highPassHz: 140,
    warmthDb: 3.2,
    reverbMix: 0.22,
    reverbDecay: 1.1,
    glueComp: 0.55,
    stereoWidth: 0.75,
    pan: 0,
    gainDb: 0,
  },
  'bright-pop': {
    preset: 'bright-pop',
    bypass: false,
    attackMs: 2,
    releaseMs: 160,
    brightnessHz: 14000,
    highPassHz: 90,
    warmthDb: -1.2,
    reverbMix: 0.12,
    reverbDecay: 0.9,
    glueComp: 0.4,
    stereoWidth: 1.1,
    pan: 0,
    gainDb: 0,
  },
  raw: RAW_MIDI_MIX,
};

export const MIDI_MIX_PRESET_LIST: readonly MidiMixPresetMeta[] = [
  {
    id: 'natural-blend',
    label: '自然融合',
    hint: '微柔起音 + 适度房间感，让合成器自然坐进歌曲同一平面',
    mix: MIDI_MIX_PRESETS['natural-blend'],
  },
  {
    id: 'felt-piano',
    label: '毡锤柔音',
    hint: '削弱琴槌脆响与高频尖刺，类似加了毡布的温暖立式钢琴',
    mix: MIDI_MIX_PRESETS['felt-piano'],
  },
  {
    id: 'warm-ambient',
    label: '空间温暖',
    hint: '更长释放与深邃暗色混响，适合抒情段落与氛围铺底',
    mix: MIDI_MIX_PRESETS['warm-ambient'],
  },
  {
    id: 'lofi-tape',
    label: 'Lo-Fi 复古',
    hint: '收窄高低频与强胶水压缩，带出温暖磁带质感',
    mix: MIDI_MIX_PRESETS['lofi-tape'],
  },
  {
    id: 'bright-pop',
    label: '清脆原声',
    hint: '保留清晰颗粒感的同时轻量去闷并做动态收敛',
    mix: MIDI_MIX_PRESETS['bright-pop'],
  },
  {
    id: 'raw',
    label: '原始干声',
    hint: '直通输出，不做任何混音处理',
    mix: MIDI_MIX_PRESETS.raw,
  },
];

export const DEFAULT_NEW_SYNTH_MIX: MidiSynthMix = { ...MIDI_MIX_PRESETS['natural-blend'] };

const VALID_PRESETS: ReadonlySet<string> = new Set<MidiMixPresetId>([
  'raw',
  'natural-blend',
  'felt-piano',
  'warm-ambient',
  'lofi-tape',
  'bright-pop',
  'custom',
]);

function clampRange(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function cloneMidiMix(mix: MidiSynthMix): MidiSynthMix {
  return { ...mix };
}

export function createMidiMixFromPreset(presetId: Exclude<MidiMixPresetId, 'custom'>): MidiSynthMix {
  const preset = MIDI_MIX_PRESETS[presetId] ?? RAW_MIDI_MIX;
  return cloneMidiMix(preset);
}

export function sanitizeMidiMix(raw: unknown, fallback: MidiSynthMix = RAW_MIDI_MIX): MidiSynthMix {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return cloneMidiMix(fallback);
  }
  const obj = raw as Record<string, unknown>;
  const preset: MidiMixPresetId =
    typeof obj.preset === 'string' && VALID_PRESETS.has(obj.preset)
      ? (obj.preset as MidiMixPresetId)
      : fallback.preset;

  return {
    preset,
    bypass: typeof obj.bypass === 'boolean' ? obj.bypass : fallback.bypass,
    attackMs: clampRange(obj.attackMs, fallback.attackMs, MIDI_MIX_PARAM_BOUNDS.attackMs.min, MIDI_MIX_PARAM_BOUNDS.attackMs.max),
    releaseMs: clampRange(obj.releaseMs, fallback.releaseMs, MIDI_MIX_PARAM_BOUNDS.releaseMs.min, MIDI_MIX_PARAM_BOUNDS.releaseMs.max),
    brightnessHz: clampRange(obj.brightnessHz, fallback.brightnessHz, MIDI_MIX_PARAM_BOUNDS.brightnessHz.min, MIDI_MIX_PARAM_BOUNDS.brightnessHz.max),
    highPassHz: clampRange(obj.highPassHz, fallback.highPassHz, MIDI_MIX_PARAM_BOUNDS.highPassHz.min, MIDI_MIX_PARAM_BOUNDS.highPassHz.max),
    warmthDb: clampRange(obj.warmthDb, fallback.warmthDb, MIDI_MIX_PARAM_BOUNDS.warmthDb.min, MIDI_MIX_PARAM_BOUNDS.warmthDb.max),
    reverbMix: clampRange(obj.reverbMix, fallback.reverbMix, MIDI_MIX_PARAM_BOUNDS.reverbMix.min, MIDI_MIX_PARAM_BOUNDS.reverbMix.max),
    reverbDecay: clampRange(obj.reverbDecay, fallback.reverbDecay, MIDI_MIX_PARAM_BOUNDS.reverbDecay.min, MIDI_MIX_PARAM_BOUNDS.reverbDecay.max),
    glueComp: clampRange(obj.glueComp, fallback.glueComp, MIDI_MIX_PARAM_BOUNDS.glueComp.min, MIDI_MIX_PARAM_BOUNDS.glueComp.max),
    stereoWidth: clampRange(obj.stereoWidth, fallback.stereoWidth, MIDI_MIX_PARAM_BOUNDS.stereoWidth.min, MIDI_MIX_PARAM_BOUNDS.stereoWidth.max),
    pan: clampRange(obj.pan, fallback.pan, MIDI_MIX_PARAM_BOUNDS.pan.min, MIDI_MIX_PARAM_BOUNDS.pan.max),
    gainDb: clampRange(obj.gainDb, fallback.gainDb, MIDI_MIX_PARAM_BOUNDS.gainDb.min, MIDI_MIX_PARAM_BOUNDS.gainDb.max),
  };
}

export function isEffectiveRawMix(mix?: MidiSynthMix | null): boolean {
  if (!mix || mix.bypass) return true;
  return (
    Math.abs(mix.attackMs - RAW_MIDI_MIX.attackMs) < 0.05 &&
    Math.abs(mix.releaseMs - RAW_MIDI_MIX.releaseMs) < 0.5 &&
    Math.abs(mix.brightnessHz - RAW_MIDI_MIX.brightnessHz) < 1 &&
    Math.abs(mix.highPassHz - RAW_MIDI_MIX.highPassHz) < 0.5 &&
    Math.abs(mix.warmthDb - RAW_MIDI_MIX.warmthDb) < 0.01 &&
    Math.abs(mix.reverbMix - RAW_MIDI_MIX.reverbMix) < 0.002 &&
    Math.abs(mix.glueComp - RAW_MIDI_MIX.glueComp) < 0.002 &&
    Math.abs(mix.stereoWidth - RAW_MIDI_MIX.stereoWidth) < 0.005 &&
    Math.abs(mix.pan - RAW_MIDI_MIX.pan) < 0.005 &&
    Math.abs(mix.gainDb - RAW_MIDI_MIX.gainDb) < 0.02
  );
}

export function getEffectiveMidiMix(mix?: MidiSynthMix | null): MidiSynthMix {
  if (!mix || mix.bypass) return cloneMidiMix(RAW_MIDI_MIX);
  return sanitizeMidiMix(mix, RAW_MIDI_MIX);
}

export function midiMixSignature(mix?: MidiSynthMix | null): string {
  if (isEffectiveRawMix(mix)) return 'raw';
  const eff = getEffectiveMidiMix(mix);
  return [
    Math.round(eff.attackMs),
    Math.round(eff.releaseMs),
    Math.round(eff.brightnessHz),
    Math.round(eff.highPassHz),
    eff.warmthDb.toFixed(1),
    eff.reverbMix.toFixed(2),
    eff.reverbDecay.toFixed(1),
    eff.glueComp.toFixed(2),
    eff.stereoWidth.toFixed(2),
    eff.pan.toFixed(2),
    eff.gainDb.toFixed(1),
  ].join(',');
}

export const MIDI_MIX_MAX_EXTRA_TAIL_SECONDS = 2.5;
export const DEFAULT_NOTE_RELEASE_SECONDS = 0.08;

/** Estimate additional tail seconds needed after note release so reverb/release tails are not hard-clipped. */
export function estimateMixTailSeconds(mix?: MidiSynthMix | null): number {
  if (isEffectiveRawMix(mix)) return DEFAULT_NOTE_RELEASE_SECONDS;
  const eff = getEffectiveMidiMix(mix);
  const releaseSec = Math.max(DEFAULT_NOTE_RELEASE_SECONDS, eff.releaseMs / 1000);
  const reverbTail = eff.reverbMix > 0.005 ? eff.reverbDecay * (0.45 + eff.reverbMix * 0.45) : 0;
  return Math.min(MIDI_MIX_MAX_EXTRA_TAIL_SECONDS, Math.max(releaseSec, releaseSec * 0.5 + reverbTail));
}

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 1;
  return Math.pow(10, db / 20);
}
