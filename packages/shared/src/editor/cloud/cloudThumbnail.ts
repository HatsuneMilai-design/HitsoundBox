export interface GeneratedThumbnail {
  filename: string;
  blob: Blob;
}

const THUMB_MAX_BYTES = 256 * 1024;
const THUMB_CACHE_MAX_ENTRIES = 80;
type EncodeThumbnail = (type: string, quality: number) => Promise<Blob | null>;

export async function generateBeatmapThumbnail(
  source: Blob,
  maxWidth = 240,
  maxHeight = 135,
): Promise<GeneratedThumbnail | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(source);
    const scale = Math.min(1, maxWidth / Math.max(1, bitmap.width), maxHeight / Math.max(1, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    let encode: EncodeThumbnail;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      encode = async (type, quality) => canvas.convertToBlob({ type, quality });
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      encode = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    } else {
      return null;
    }
    for (const [type, quality, ext] of [['image/webp', 0.8, 'webp'], ['image/jpeg', 0.82, 'jpg']] as const) {
      const blob = await encode(type, quality).catch(() => null);
      if (blob?.type === type && blob.size > 0 && blob.size <= THUMB_MAX_BYTES) {
        return { filename: `.hsb-thumb.${ext}`, blob };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export class CloudThumbnailCache {
  private readonly maxEntries: number;
  private readonly urls = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<string | null>>();
  private generation = 0;

  constructor(maxEntries = THUMB_CACHE_MAX_ENTRIES) {
    this.maxEntries = Number.isInteger(maxEntries) ? Math.max(1, Math.min(maxEntries, THUMB_CACHE_MAX_ENTRIES)) : THUMB_CACHE_MAX_ENTRIES;
  }

  get(userId: number, sha: string): string | null {
    const key = `${userId}:${sha}`;
    const url = this.urls.get(key);
    if (!url) return null;
    this.urls.delete(key);
    this.urls.set(key, url);
    return url;
  }

  async getOrLoad(userId: number, sha: string, fetcher: (sha: string) => Promise<Blob>): Promise<string | null> {
    const existing = this.get(userId, sha);
    if (existing) return existing;
    const key = `${userId}:${sha}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const generation = this.generation;
    // Register the promise before invoking a fetcher that can throw synchronously.
    const job = Promise.resolve().then(async () => {
      try {
        if (generation !== this.generation) return null;
        const blob = await fetcher(sha);
        if (generation !== this.generation || !blob.size || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
        if (typeof createImageBitmap === 'function') {
          // Let the existing placeholder handle damaged preview bytes without retaining an ObjectURL.
          (await createImageBitmap(blob)).close();
          if (generation !== this.generation) return null;
        }
        const url = URL.createObjectURL(blob);
        if (this.urls.size >= this.maxEntries) {
          const oldest = this.urls.keys().next().value;
          if (oldest !== undefined) {
            const oldUrl = this.urls.get(oldest);
            this.urls.delete(oldest);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
          }
        }
        this.urls.set(key, url);
        return url;
      } catch {
        return null;
      } finally {
        if (generation === this.generation) this.inflight.delete(key);
      }
    });
    this.inflight.set(key, job);
    return job;
  }

  revokeAll(): void {
    this.generation++;
    for (const url of this.urls.values()) {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
    this.urls.clear();
    this.inflight.clear();
  }
}
