export const KEY_OFFSETS: Record<string, number> = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
export function keyboardNote(e: { code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }, base: number): number | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || !Object.hasOwn(KEY_OFFSETS, e.code)) return null;
  return base + KEY_OFFSETS[e.code];
}
export function isTypingTarget(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  return !!target && (!!target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName ?? ''));
}
export type MidiMessage = { kind: 'on'; channel: number; note: number; velocity: number } | { kind: 'off'; channel: number; note: number } | { kind: 'stop'; channel: number };
export function midiMessage(bytes: ArrayLike<number>): MidiMessage | null {
  if (bytes.length < 3) return null;
  const [status, note, velocity] = [bytes[0], bytes[1], bytes[2]];
  if (!Number.isInteger(status) || note < 0 || note > 127 || velocity < 0 || velocity > 127) return null;
  const kind = status & 0xf0, channel = status & 15;
  if (kind === 0x90 && velocity > 0) return { kind: 'on', channel, note, velocity: velocity / 127 };
  if (kind === 0x80 || kind === 0x90) return { kind: 'off', channel, note };
  if (kind === 0xb0 && (note === 120 || note === 123)) return { kind: 'stop', channel };
  return null;
}
