import { clampMidiPitch } from './midiTrack';
import { detectMidiPitch } from './pitchDetect';

export const CUSTOM_MIDI_MAX_BYTES = 20 * 1024 * 1024;
export const CUSTOM_MIDI_ALLOWED_EXT_RE = /\.(wav|ogg|mp3)$/i;

export interface CustomAudioBufferLike {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length?: number;
  getChannelData(channel: number): Float32Array;
}

/** Strip common audio extension and control characters for a clean display name. */
export function stripAudioExtension(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  let clean = '';
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      clean += base[i];
    }
  }
  const stripped = clean.trim().replace(CUSTOM_MIDI_ALLOWED_EXT_RE, '').trim();
  return stripped || '自定义音效';
}

/** Validate local audio file extension and size for MIDI custom timbre import. */
export function isSupportedCustomAudioFile(file: {
  name: string;
  type?: string;
  size?: number;
}): { ok: true } | { ok: false; reason: string } {
  if (!CUSTOM_MIDI_ALLOWED_EXT_RE.test(file.name.trim())) {
    return { ok: false, reason: '仅支持 .wav / .ogg / .mp3 格式的音频文件' };
  }
  if (typeof file.size === 'number') {
    if (file.size <= 0) {
      return { ok: false, reason: '音频文件内容为空' };
    }
    if (file.size > CUSTOM_MIDI_MAX_BYTES) {
      return { ok: false, reason: '音频文件大小不能超过 20 MiB' };
    }
  }
  return { ok: true };
}

/**
 * Mix up to 2 channels down to mono and detect the fundamental MIDI pitch via YIN.
 * Falls back to C4 (MIDI 60) with `detectedPitch: null` when unpitched/noisy.
 */
export function detectRootNoteFromAudioBuffer(buffer: CustomAudioBufferLike): {
  rootNote: number;
  detectedPitch: number | null;
} {
  if (!buffer || !(buffer.sampleRate > 0) || buffer.numberOfChannels <= 0) {
    return { rootNote: 60, detectedPitch: null };
  }
  const ch0 = buffer.getChannelData(0);
  if (!ch0 || ch0.length < 64) {
    return { rootNote: 60, detectedPitch: null };
  }
  let mono: Float32Array;
  if (buffer.numberOfChannels > 1) {
    const ch1 = buffer.getChannelData(1);
    const len = Math.min(ch0.length, ch1.length);
    mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mono[i] = 0.5 * (ch0[i] + ch1[i]);
    }
  } else {
    mono = ch0;
  }

  const detected = detectMidiPitch(mono, buffer.sampleRate);
  if (detected === null || !Number.isFinite(detected)) {
    return { rootNote: 60, detectedPitch: null };
  }
  const clamped = clampMidiPitch(detected);
  return { rootNote: clamped, detectedPitch: clamped };
}

interface ImportOwner {
  projectId: string | null;
  midiKey: string | null;
  channelIds: readonly string[];
}

/** React state alone cannot exclude two drops in the same event turn. */
export function beginCustomTimbreImport(
  lock: { busy: boolean; serial: number },
  channelId: string | null,
  current: () => ImportOwner,
) {
  if (lock.busy) return null;
  const { projectId, midiKey, channelIds } = current();
  if (channelId !== null && !channelIds.includes(channelId)) return null;
  lock.busy = true;
  const serial = ++lock.serial;
  return {
    owns() {
      const live = current();
      return lock.busy && lock.serial === serial && live.projectId === projectId && live.midiKey === midiKey &&
        (channelId === null || live.channelIds.includes(channelId));
    },
    finish() {
      if (serial !== lock.serial) return false;
      lock.busy = false;
      return true;
    },
  };
}
