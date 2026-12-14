import { DEFAULT_PATCH, type Patch } from './model';
import type { SoundEntry } from '@/types';
import { entryKey, entryUrl } from '@/lib/api';
import { DRUM_LIBRARY_BASE_URL, INSTRUMENT_LIBRARY_BASE_URL } from '@/lib/builtinDrums';
import { decodeSample, fetchSample } from './render';
import { drumSampleUrl, parseSampleOrigin, type SampleOrigin } from './drumSources';
export type AudioInput = { kind: 'file'; file: File } | { kind: 'library'; entry: SoundEntry } | { kind: 'drum'; name: string; origin: Extract<SampleOrigin, { kind: 'drum' }> };
export async function readWorkshopInput(context: BaseAudioContext, input: AudioInput, signal: AbortSignal): Promise<{ name: string; blob: Blob; buffer: AudioBuffer; origin?: SampleOrigin }> {
  let name: string, blob: Blob, origin: SampleOrigin | undefined;
  if (input.kind === 'file') { name = input.file.name; blob = input.file; }
  else if (input.kind === 'library') {
    name = input.entry.name;
    const slash = input.entry.path.indexOf('/');
    const isBuiltinSample = input.entry.baseUrl === DRUM_LIBRARY_BASE_URL || input.entry.baseUrl === INSTRUMENT_LIBRARY_BASE_URL;
    const drumOrigin = isBuiltinSample && slash > 0
      ? parseSampleOrigin({
          kind: 'drum',
          packId: input.entry.path.slice(0, slash),
          file: input.entry.path.slice(slash + 1),
          ...(input.entry.rootNote !== undefined ? { rootNote: input.entry.rootNote } : {}),
        })
      : null;
    origin = drumOrigin ?? { kind: 'library', name, key: entryKey(input.entry) };
    blob = await fetchSample(entryUrl(input.entry), signal);
  }
  else { const valid = parseSampleOrigin(input.origin); if (!valid || valid.kind !== 'drum') throw new Error('内置采样来源无效'); name = input.name; origin = valid; blob = await fetchSample(drumSampleUrl(valid), signal); }
  signal.throwIfAborted();
  const buffer = await decodeSample(context, blob, input.kind === 'file' ? 15 : 30);
  signal.throwIfAborted();
  return { name, blob, buffer, ...(origin ? { origin } : {}) };
}
/** 导入读取实际原音作为新起点，不把上一份合成音色的移调和效果链悄悄套上去。 */
export function cleanSamplePatch(previous: Patch, name: string, duration: number, origin?: SampleOrigin): Patch {
  const root = origin?.kind === 'drum' ? origin.rootNote ?? 60 : 60;
  const patch: Patch = { ...structuredClone(previous), mode: 'sample', name: name.replace(/\.[^.]+$/, '').slice(0, 80), note: root, root, tune: 0, fine: 0, start: 0, end: duration, pitchMode: 'resample', attack: .001, decay: .005, sustain: 1, release: .005, effects: structuredClone(DEFAULT_PATCH.effects) };
  delete patch.target; delete patch.presetBank; delete patch.sequence; delete patch.loop;
  return patch;
}
