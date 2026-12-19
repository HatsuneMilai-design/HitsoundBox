/** Only top-level gain is applied after rendering. Sequence pulse gains shape the sound. */
export function renderPatchKey(patch: object): string {
  return JSON.stringify({ ...patch, gain: undefined, name: undefined, offset: undefined, target: undefined });
}

interface Track {
  id: string;
  patch: object;
  note: number;
  sample: AudioBuffer | null;
}
interface Entry {
  key: string;
  buffer: AudioBuffer;
  bytes: number;
}

/** One pre-gain render per track, sharing the mix's memory budget. */
export class TrackRenderCache {
  private readonly sources = new WeakMap<AudioBuffer, number>();
  private serial = 0;
  private readonly tracks = new Map<string, Entry>();
  private readonly latest = new Map<string, symbol>();
  private bytes = 0;
  private budget = 0;

  clear() {
    this.latest.clear();
    this.tracks.clear();
    this.bytes = 0;
  }

  resize(bytes: number) {
    this.budget = bytes;
    for (const [id, entry] of this.tracks) {
      if (this.bytes <= bytes) break;
      this.tracks.delete(id);
      this.bytes -= entry.bytes;
    }
  }

  async render(track: Track, signal: AbortSignal | undefined, work: () => Promise<AudioBuffer>) {
    signal?.throwIfAborted();
    const { id, sample, note, patch } = track;
    if (sample && !this.sources.has(sample)) this.sources.set(sample, ++this.serial);
    const key = JSON.stringify([sample && this.sources.get(sample), note, renderPatchKey(patch)]);
    const hit = this.tracks.get(id);
    if (hit?.key === key) return hit.buffer;

    const request = Symbol();
    this.latest.set(id, request);
    try {
      const buffer = await work();
      signal?.throwIfAborted();
      if (this.latest.get(id) !== request) return buffer;
      const bytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      if (bytes <= this.budget) {
        this.bytes -= this.tracks.get(id)?.bytes ?? 0;
        this.tracks.delete(id);
        this.tracks.set(id, { key, buffer, bytes });
        this.bytes += bytes;
        this.resize(this.budget);
      }
      return buffer;
    } finally {
      if (this.latest.get(id) === request) this.latest.delete(id);
    }
  }
}
