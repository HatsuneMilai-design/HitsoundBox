/**
 * audition — one-shot sample preview through the shared AudioContext.
 * Used by the library page (category tree hover).
 *
 * Every audition is peak-normalized (gain = min(1, 0.89/peak), ≈ −1 dBFS
 * headroom, never amplifies quiet samples) and gets 5ms linear fade-in/out
 * ramps (anti-click).
 */
import { getAudioBlob } from '../audioCache';
import { resolveSoundFetchUrl } from '../api';
import { measureChannels, normalizeGain, fadeWindow } from './analysis';
import { claimAudition, releaseAudition } from './auditionGate';
import { musicDucking } from './musicDucking';
import { decodeAudioDataWithFallback } from './wavFallback';

let ctx: AudioContext | null = null;

/** Shared AudioContext for sample audition. Resumes on gesture. */
function getAudioContext(): AudioContext {
  if (!ctx) {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
  }
  if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') void ctx.resume().catch(() => {});
  return ctx;
}

/** Exclusive audition: the currently playing source (only one at a time). */
let currentSource: AudioBufferSourceNode | null = null;
let generation = 0;
let pending: AbortController | null = null;
let activeDuckToken: string | null = null;
// 仅保留最近一份、最多16MiB PCM；用Blob身份而非URL识别声音变化。
let decoded: { blob: Blob; promise: Promise<AudioBuffer> } | null = null;
const MAX_PCM_BYTES = 16 * 1024 * 1024;
async function decodeOnce(blob: Blob, url: string, signal?: AbortSignal): Promise<AudioBuffer> {
  if (decoded?.blob === blob) return decoded.promise;
  const data = await blob.arrayBuffer(); signal?.throwIfAborted();
  const entry = {
    blob,
    promise: decodeAudioDataWithFallback(getAudioContext(), data, { allowSilentEmpty: true }),
  };
  decoded = entry;
  try {
    const buffer = await entry.promise;
    void import('./peaksCache')
      .then(({ seedPeaksFromBuffer }) => seedPeaksFromBuffer(url, buffer))
      .catch(() => {});
    if (buffer.length * buffer.numberOfChannels * 4 > MAX_PCM_BYTES && decoded === entry) decoded = null;
    return buffer;
  } catch (error) { if (decoded === entry) decoded = null; throw error; }
}

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) out.push(buffer.getChannelData(ch));
  return out;
}

/** Decoded buffer of a library sound (shared cache; for duration/waveform). */
export async function getAuditionBuffer(relPath: string, signal?: AbortSignal): Promise<AudioBuffer> {
  const url = resolveSoundFetchUrl(relPath);
  const blob = await getAudioBlob(url, { signal });
  signal?.throwIfAborted();
  return decodeOnce(blob, url, signal);
}

/** Peak normalization + 5ms fade ramps on the gain envelope. */
function wireEnvelope(gain: GainNode, buffer: AudioBuffer, target: number): void {
  const ac = getAudioContext();
  const now = ac.currentTime;
  const { fadeInEnd, fadeOutStart } = fadeWindow(buffer.duration);
  const g = gain.gain;
  g.setValueAtTime(0, now);
  if (fadeInEnd > 0) g.linearRampToValueAtTime(target, now + fadeInEnd);
  else g.setValueAtTime(target, now);
  if (fadeOutStart > fadeInEnd) g.setValueAtTime(target, now + fadeOutStart);
  g.linearRampToValueAtTime(0, now + buffer.duration);
}

/** Play a buffer once through source → gain → destination. */
function playBuffer(buffer: AudioBuffer, volume: number): AudioBufferSourceNode {
  const ac = getAudioContext();
  const source = ac.createBufferSource();
  source.buffer = buffer;
  const gain = ac.createGain();
  // 试听增益 = 调用方音量 × 峰值归一化。
  wireEnvelope(gain, buffer, volume * normalizeGain(measureChannels(channelsOf(buffer)).peak));
  source.connect(gain).connect(ac.destination);
  source.start();
  return source;
}

/** Audition a library sound by relative path OR absolute URL (/community/…). */
export async function auditionLibrarySound(relPath: string, volume: number): Promise<void> {
  stopLibraryAudition();
  const mine = generation, controller = new AbortController(); pending = controller;
  const duckToken = `library-audition:${mine}`;
  activeDuckToken = duckToken;
  claimAudition('library-audition', stopLibraryAudition);
  try {
    getAudioContext(); // 在用户手势内恢复，而不是等网络完成才resume。
    const [buffer] = await Promise.all([
      getAuditionBuffer(relPath, controller.signal),
      musicDucking.requestDuck(duckToken, controller.signal),
    ]);
    if (mine !== generation || controller.signal.aborted) {
      musicDucking.releaseDuck(duckToken);
      return;
    }
    const source = playBuffer(buffer, volume); currentSource = source;
    source.onended = () => {
      if (currentSource === source) {
        currentSource = null;
        if (activeDuckToken === duckToken) activeDuckToken = null;
        releaseAudition('library-audition');
        musicDucking.releaseDuck(duckToken);
      }
    };
  } catch (error) {
    musicDucking.releaseDuck(duckToken);
    if (activeDuckToken === duckToken) activeDuckToken = null;
    if (mine !== generation || controller.signal.aborted) return;
    releaseAudition('library-audition');
    throw error;
  } finally { if (pending === controller) pending = null; }
}

/** 停掉正在播的音效库试听（互斥 / 离开时用）。 */
export function stopLibraryAudition(): void {
  generation++; pending?.abort(); pending = null;
  releaseAudition('library-audition');
  if (activeDuckToken) {
    const token = activeDuckToken;
    activeDuckToken = null;
    musicDucking.releaseDuck(token);
  }
  if (!currentSource) return;
  const prev = currentSource;
  currentSource = null;
  try {
    prev.stop();
  } catch {
    /* already stopped */
  }
}
