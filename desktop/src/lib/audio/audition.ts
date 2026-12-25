/**
 * audition — one-shot sample preview through the shared AudioContext.
 * Used by the library page (category tree hover).
 *
 * Every audition is peak-normalized (gain = min(1, 0.89/peak), ≈ −1 dBFS
 * headroom, never amplifies quiet samples) and gets 5ms linear fade-in/out
 * ramps (anti-click).
 */
import { getAudioBlob, onAudioCacheInvalidate } from '../audioCache';
import { resolveSoundFetchUrl } from '../api';
import { measureChannels, normalizeGain, fadeWindow } from './analysis';
import { claimAudition, releaseAudition } from './auditionGate';
import { musicDucking } from './musicDucking';
import { seedPeaksFromBuffer } from './peaksCache';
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

function canonicalUrl(url: string): string {
  if (typeof window === 'undefined') return url;
  const target = new URL(url, window.location.href);
  return target.origin === window.location.origin ? target.pathname + target.search : target.href;
}

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) out.push(buffer.getChannelData(ch));
  return out;
}

export interface DecodedAuditionEntry {
  blob: Blob;
  buffer: AudioBuffer;
  normGain: number;
  pcmBytes: number;
}

const MAX_DECODED_ENTRIES = 128;
const MAX_DECODED_PCM_BYTES = 32 * 1024 * 1024;
const decodedCache = new Map<string, DecodedAuditionEntry>();
const inflightDecode = new Map<string, Promise<DecodedAuditionEntry>>();
let decodedPcmBytes = 0;
let decodeInvalidationEpoch = 0;

function evictDecodedUrl(key: string): void {
  const existing = decodedCache.get(key);
  if (existing) {
    decodedPcmBytes -= existing.pcmBytes;
    decodedCache.delete(key);
  }
}

function rememberDecoded(key: string, entry: DecodedAuditionEntry): void {
  evictDecodedUrl(key);
  if (entry.pcmBytes > MAX_DECODED_PCM_BYTES) return;
  decodedCache.set(key, entry);
  decodedPcmBytes += entry.pcmBytes;
  while (decodedCache.size > MAX_DECODED_ENTRIES || decodedPcmBytes > MAX_DECODED_PCM_BYTES) {
    const oldest = decodedCache.keys().next().value;
    if (oldest === undefined) break;
    evictDecodedUrl(oldest);
  }
}

onAudioCacheInvalidate((prefix) => {
  decodeInvalidationEpoch++;
  for (const key of decodedCache.keys()) {
    if (prefix === undefined || key.startsWith(prefix)) {
      evictDecodedUrl(key);
    }
  }
});

export function clearDecodedAuditionCacheForTests(): void {
  decodeInvalidationEpoch++;
  decodedCache.clear();
  inflightDecode.clear();
  decodedPcmBytes = 0;
}

async function getDecodedAudition(rawUrl: string, signal?: AbortSignal): Promise<DecodedAuditionEntry> {
  signal?.throwIfAborted();
  const url = canonicalUrl(rawUrl);
  const hit = decodedCache.get(url);
  if (hit) {
    decodedCache.delete(url);
    decodedCache.set(url, hit);
    return hit;
  }

  let pendingDecode = inflightDecode.get(url);
  if (!pendingDecode) {
    const epoch = decodeInvalidationEpoch;
    pendingDecode = (async () => {
      const blob = await getAudioBlob(url);
      const data = await blob.arrayBuffer();
      const buffer = await decodeAudioDataWithFallback(getAudioContext(), data, { allowSilentEmpty: true });
      const normGain = normalizeGain(measureChannels(channelsOf(buffer)).peak);
      seedPeaksFromBuffer(url, buffer, normGain);
      const pcmBytes = buffer.length * buffer.numberOfChannels * 4;
      const entry: DecodedAuditionEntry = { blob, buffer, normGain, pcmBytes };
      if (epoch === decodeInvalidationEpoch) {
        rememberDecoded(url, entry);
      }
      return entry;
    })().finally(() => {
      if (inflightDecode.get(url) === pendingDecode) {
        inflightDecode.delete(url);
      }
    });
    inflightDecode.set(url, pendingDecode);
  }

  if (!signal) return pendingDecode;
  return new Promise<DecodedAuditionEntry>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('操作已取消', 'AbortError'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    void pendingDecode.then(
      (entry) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) onAbort();
        else resolve(entry);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Exclusive audition: the currently playing source (only one at a time). */
let currentSource: AudioBufferSourceNode | null = null;
let generation = 0;
let pending: AbortController | null = null;
let activeDuckToken: string | null = null;

/** Decoded buffer of a library sound (shared cache; for duration/waveform). */
export async function getAuditionBuffer(relPath: string, signal?: AbortSignal): Promise<AudioBuffer> {
  const entry = await getDecodedAudition(resolveSoundFetchUrl(relPath), signal);
  return entry.buffer;
}

/** 5ms fade-in/out anti-click envelope on a unit-gain node (0 -> 1 -> 0). */
function wireUnitEnvelope(gain: GainNode, buffer: AudioBuffer): void {
  const ac = getAudioContext();
  const now = ac.currentTime;
  const { fadeInEnd, fadeOutStart } = fadeWindow(buffer.duration);
  const g = gain.gain;
  g.setValueAtTime(0, now);
  if (fadeInEnd > 0) g.linearRampToValueAtTime(1, now + fadeInEnd);
  else g.setValueAtTime(1, now);
  if (fadeOutStart > fadeInEnd) g.setValueAtTime(1, now + fadeOutStart);
  g.linearRampToValueAtTime(0, now + buffer.duration);
}

/** Play a buffer once through source -> envGain -> volGain -> destination. */
function playDecodedEntry(
  entry: DecodedAuditionEntry,
  volume: number,
): { source: AudioBufferSourceNode; volGain: GainNode } {
  const ac = getAudioContext();
  const source = ac.createBufferSource();
  source.buffer = entry.buffer;
  const envGain = ac.createGain();
  wireUnitEnvelope(envGain, entry.buffer);
  const volGain = ac.createGain();
  volGain.gain.value = volume * entry.normGain;
  source.connect(envGain).connect(volGain).connect(ac.destination);
  source.start();
  return { source, volGain };
}

export interface SoundCardPlaybackOptions {
  url: string;
  volume: number;
  duckToken: string;
  onPlayStart?: () => void;
  onEnded?: () => void;
  onError?: (error: unknown) => void;
}

export interface SoundCardPlaybackHandle {
  stop(): void;
  setVolume(volume: number): void;
}

/**
 * 首页 / 收藏卡片专用 Web Audio 试听句柄：
 * - 命中内存解码 LRU 且无背景音乐避让等待时，点击当帧 0ms 同步起播；
 * - 独立 envGain 与 volGain，支持播放中实时拖动音量条不破坏防爆音包络。
 */
export function startSoundCardPlayback(options: SoundCardPlaybackOptions): SoundCardPlaybackHandle {
  const controller = new AbortController();
  let stopped = false;
  let currentVolume = options.volume;
  let activeSource: AudioBufferSourceNode | null = null;
  let activeVolGain: GainNode | null = null;
  let activeNormGain = 1;

  getAudioContext();

  const cleanupDuck = () => {
    musicDucking.releaseDuck(options.duckToken);
  };

  const launch = (entry: DecodedAuditionEntry) => {
    if (stopped || controller.signal.aborted) {
      cleanupDuck();
      return;
    }
    activeNormGain = entry.normGain;
    const { source, volGain } = playDecodedEntry(entry, currentVolume);
    activeSource = source;
    activeVolGain = volGain;
    source.onended = () => {
      if (activeSource === source) {
        activeSource = null;
        activeVolGain = null;
      }
      cleanupDuck();
      if (!stopped) options.onEnded?.();
    };
    options.onPlayStart?.();
  };

  const key = canonicalUrl(options.url);
  const syncHit = decodedCache.get(key);
  if (syncHit && !musicDucking.hasPlayingMusic()) {
    decodedCache.delete(key);
    decodedCache.set(key, syncHit);
    void musicDucking.requestDuck(options.duckToken, controller.signal);
    launch(syncHit);
  } else {
    void Promise.all([
      getDecodedAudition(options.url, controller.signal),
      musicDucking.requestDuck(options.duckToken, controller.signal),
    ])
      .then(([entry]) => {
        launch(entry);
      })
      .catch((error) => {
        cleanupDuck();
        if (stopped || controller.signal.aborted) return;
        options.onError?.(error);
      });
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      controller.abort();
      cleanupDuck();
      if (activeSource) {
        const src = activeSource;
        activeSource = null;
        activeVolGain = null;
        src.onended = null;
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
      }
    },
    setVolume(nextVolume: number) {
      currentVolume = nextVolume;
      if (activeVolGain) {
        activeVolGain.gain.value = nextVolume * activeNormGain;
      }
    },
  };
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
    const [entry] = await Promise.all([
      getDecodedAudition(resolveSoundFetchUrl(relPath), controller.signal),
      musicDucking.requestDuck(duckToken, controller.signal),
    ]);
    if (mine !== generation || controller.signal.aborted) {
      musicDucking.releaseDuck(duckToken);
      return;
    }
    const { source } = playDecodedEntry(entry, volume);
    currentSource = source;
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
