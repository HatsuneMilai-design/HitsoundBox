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
  /** Warmth EQ at 190 Hz in dB (-6..+6). */
  warmthDb: number;
  /** 320 Hz mid-low mud cut in dB (-6..0). */
  mudCutDb: number;
  /** 3.2 kHz presence/recess EQ in dB (-6..+6). */
  presenceDb: number;
  /** 10 kHz air shelf EQ in dB (-6..+6). */
  airDb: number;
  /** Analog-style tape saturation amount (0..1). */
  saturation: number;
  /** Reverb wet mix ratio (0..1). */
  reverbMix: number;
  /** Reverb RT60-like decay time in seconds (0.4..3.2). */
  reverbDecay: number;
  /** Reverb pre-delay in ms (0..80). */
  reverbPreDelayMs: number;
  /** Reverb tail high-frequency damping cutoff in Hz (1200..10000). */
  reverbDampHz: number;
  /** Gentle glue compression amount (0..1). */
  glueComp: number;
  /** Compressor attack time in ms (3..60). */
  compAttackMs: number;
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
  mudCutDb: { min: -6, max: 0, step: 0.1 },
  presenceDb: { min: -6, max: 6, step: 0.2 },
  airDb: { min: -6, max: 6, step: 0.2 },
  saturation: { min: 0, max: 1, step: 0.01 },
  reverbMix: { min: 0, max: 1, step: 0.01 },
  reverbDecay: { min: 0.4, max: 3.2, step: 0.1 },
  reverbPreDelayMs: { min: 0, max: 80, step: 1 },
  reverbDampHz: { min: 1200, max: 10000, step: 50 },
  glueComp: { min: 0, max: 1, step: 0.01 },
  compAttackMs: { min: 3, max: 60, step: 1 },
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
  mudCutDb: 0,
  presenceDb: 0,
  airDb: 0,
  saturation: 0,
  reverbMix: 0,
  reverbDecay: 1.0,
  reverbPreDelayMs: 20,
  reverbDampHz: 4500,
  glueComp: 0,
  compAttackMs: 25,
  stereoWidth: 1,
  pan: 0,
  gainDb: 0,
};

export const MIDI_MIX_PRESETS: Record<Exclude<MidiMixPresetId, 'custom'>, MidiSynthMix> = {
  'natural-blend': {
    preset: 'natural-blend',
    bypass: false,
    attackMs: 6,
    releaseMs: 220,
    brightnessHz: 11500,
    highPassHz: 90,
    warmthDb: 0.8,
    mudCutDb: -1.8,
    presenceDb: -1.2,
    airDb: 0.6,
    saturation: 0.12,
    reverbMix: 0.14,
    reverbDecay: 1.0,
    reverbPreDelayMs: 24,
    reverbDampHz: 3800,
    glueComp: 0.28,
    compAttackMs: 22,
    stereoWidth: 1.02,
    pan: 0,
    gainDb: 0,
  },
  'felt-piano': {
    preset: 'felt-piano',
    bypass: false,
    attackMs: 14,
    releaseMs: 360,
    brightnessHz: 4800,
    highPassHz: 80,
    warmthDb: 1.6,
    mudCutDb: -2.2,
    presenceDb: -2.4,
    airDb: 0,
    saturation: 0.22,
    reverbMix: 0.22,
    reverbDecay: 1.3,
    reverbPreDelayMs: 22,
    reverbDampHz: 3000,
    glueComp: 0.34,
    compAttackMs: 28,
    stereoWidth: 0.92,
    pan: 0,
    gainDb: 0,
  },
  'warm-ambient': {
    preset: 'warm-ambient',
    bypass: false,
    attackMs: 22,
    releaseMs: 580,
    brightnessHz: 6800,
    highPassHz: 115,
    warmthDb: 1.2,
    mudCutDb: -2.5,
    presenceDb: -2.2,
    airDb: 0.8,
    saturation: 0.16,
    reverbMix: 0.36,
    reverbDecay: 2.1,
    reverbPreDelayMs: 14,
    reverbDampHz: 3200,
    glueComp: 0.32,
    compAttackMs: 18,
    stereoWidth: 1.22,
    pan: 0,
    gainDb: 0,
  },
  'lofi-tape': {
    preset: 'lofi-tape',
    bypass: false,
    attackMs: 10,
    releaseMs: 200,
    brightnessHz: 3600,
    highPassHz: 160,
    warmthDb: 1.4,
    mudCutDb: -1.5,
    presenceDb: -1.6,
    airDb: 0,
    saturation: 0.42,
    reverbMix: 0.18,
    reverbDecay: 1.0,
    reverbPreDelayMs: 16,
    reverbDampHz: 2400,
    glueComp: 0.52,
    compAttackMs: 12,
    stereoWidth: 0.72,
    pan: 0,
    gainDb: 0,
  },
  'bright-pop': {
    preset: 'bright-pop',
    bypass: false,
    attackMs: 2,
    releaseMs: 150,
    brightnessHz: 15500,
    highPassHz: 115,
    warmthDb: -0.4,
    mudCutDb: -1.6,
    presenceDb: -0.4,
    airDb: 1.4,
    saturation: 0.1,
    reverbMix: 0.1,
    reverbDecay: 0.8,
    reverbPreDelayMs: 28,
    reverbDampHz: 4600,
    glueComp: 0.36,
    compAttackMs: 28,
    stereoWidth: 1.08,
    pan: 0,
    gainDb: 0,
  },
  raw: RAW_MIDI_MIX,
};

export const MIDI_MIX_PRESET_LIST: readonly MidiMixPresetMeta[] = [
  {
    id: 'natural-blend',
    label: '自然融合',
    hint: '避让伴奏底鼓并微削 320Hz 闷感与 3kHz 尖刺，让音色自然坐进歌曲同一平面',
    mix: MIDI_MIX_PRESETS['natural-blend'],
  },
  {
    id: 'felt-piano',
    label: '毡锤柔音',
    hint: '柔和削弱琴槌尖刺且不拖拍，搭配轻度磁带暖染，呈现贴耳温暖的毡锤钢琴质感',
    mix: MIDI_MIX_PRESETS['felt-piano'],
  },
  {
    id: 'warm-ambient',
    label: '空间温暖',
    hint: '主动退居幕后的宽广暗色空间铺底，高通去闷避免和弦尾音糊成一团',
    mix: MIDI_MIX_PRESETS['warm-ambient'],
  },
  {
    id: 'lofi-tape',
    label: 'Lo-Fi 复古',
    hint: '模拟磁带饱和 + 紧凑中频聚焦，带出温暖复古颗粒感而不发糊',
    mix: MIDI_MIX_PRESETS['lofi-tape'],
  },
  {
    id: 'bright-pop',
    label: '清脆原声',
    hint: '清晰空气感与干净瞬态，轻量去闷并稳住动态，清亮穿透但不刺耳抢戏',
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
    mudCutDb: clampRange(obj.mudCutDb, fallback.mudCutDb, MIDI_MIX_PARAM_BOUNDS.mudCutDb.min, MIDI_MIX_PARAM_BOUNDS.mudCutDb.max),
    presenceDb: clampRange(obj.presenceDb, fallback.presenceDb, MIDI_MIX_PARAM_BOUNDS.presenceDb.min, MIDI_MIX_PARAM_BOUNDS.presenceDb.max),
    airDb: clampRange(obj.airDb, fallback.airDb, MIDI_MIX_PARAM_BOUNDS.airDb.min, MIDI_MIX_PARAM_BOUNDS.airDb.max),
    saturation: clampRange(obj.saturation, fallback.saturation, MIDI_MIX_PARAM_BOUNDS.saturation.min, MIDI_MIX_PARAM_BOUNDS.saturation.max),
    reverbMix: clampRange(obj.reverbMix, fallback.reverbMix, MIDI_MIX_PARAM_BOUNDS.reverbMix.min, MIDI_MIX_PARAM_BOUNDS.reverbMix.max),
    reverbDecay: clampRange(obj.reverbDecay, fallback.reverbDecay, MIDI_MIX_PARAM_BOUNDS.reverbDecay.min, MIDI_MIX_PARAM_BOUNDS.reverbDecay.max),
    reverbPreDelayMs: clampRange(obj.reverbPreDelayMs, fallback.reverbPreDelayMs, MIDI_MIX_PARAM_BOUNDS.reverbPreDelayMs.min, MIDI_MIX_PARAM_BOUNDS.reverbPreDelayMs.max),
    reverbDampHz: clampRange(obj.reverbDampHz, fallback.reverbDampHz, MIDI_MIX_PARAM_BOUNDS.reverbDampHz.min, MIDI_MIX_PARAM_BOUNDS.reverbDampHz.max),
    glueComp: clampRange(obj.glueComp, fallback.glueComp, MIDI_MIX_PARAM_BOUNDS.glueComp.min, MIDI_MIX_PARAM_BOUNDS.glueComp.max),
    compAttackMs: clampRange(obj.compAttackMs, fallback.compAttackMs, MIDI_MIX_PARAM_BOUNDS.compAttackMs.min, MIDI_MIX_PARAM_BOUNDS.compAttackMs.max),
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
    Math.abs((mix.mudCutDb ?? RAW_MIDI_MIX.mudCutDb) - RAW_MIDI_MIX.mudCutDb) < 0.01 &&
    Math.abs((mix.presenceDb ?? RAW_MIDI_MIX.presenceDb) - RAW_MIDI_MIX.presenceDb) < 0.01 &&
    Math.abs((mix.airDb ?? RAW_MIDI_MIX.airDb) - RAW_MIDI_MIX.airDb) < 0.01 &&
    Math.abs((mix.saturation ?? RAW_MIDI_MIX.saturation) - RAW_MIDI_MIX.saturation) < 0.002 &&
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
    eff.mudCutDb.toFixed(1),
    eff.presenceDb.toFixed(1),
    eff.airDb.toFixed(1),
    eff.saturation.toFixed(2),
    eff.reverbMix.toFixed(2),
    eff.reverbDecay.toFixed(1),
    Math.round(eff.reverbPreDelayMs),
    Math.round(eff.reverbDampHz),
    eff.glueComp.toFixed(2),
    Math.round(eff.compAttackMs),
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
  const reverbTail =
    eff.reverbMix > 0.005
      ? eff.reverbPreDelayMs / 1000 + eff.reverbDecay * (0.45 + eff.reverbMix * 0.45)
      : 0;
  return Math.min(MIDI_MIX_MAX_EXTRA_TAIL_SECONDS, Math.max(releaseSec, releaseSec * 0.5 + reverbTail));
}

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 1;
  return Math.pow(10, db / 20);
}
