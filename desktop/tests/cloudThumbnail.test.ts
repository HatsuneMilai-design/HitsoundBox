import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudThumbnailCache, generateBeatmapThumbnail } from '@/editor/cloud/cloudThumbnail';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const image = new Blob(['image'], { type: 'image/jpeg' });

function pendingBlob() {
  let resolve!: (blob: Blob) => void;
  const promise = new Promise<Blob>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function canvasFixture(first: Blob, second = image) {
  const close = vi.fn();
  const drawImage = vi.fn();
  const bitmap = { width: 800, height: 600, close };
  const convertToBlob = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage }; } convertToBlob = convertToBlob; });
  return { bitmap, close, drawImage, convertToBlob };
}

describe('cloud thumbnails', () => {
  it.each([
    new Blob(['PNG downgrade'], { type: 'image/png' }),
    new Blob([], { type: 'image/webp' }),
    new Blob([new Uint8Array(256 * 1024 + 1)], { type: 'image/webp' }),
  ])('falls back to bounded JPEG when WebP encoding returns an unusable result', async (first) => {
    const { bitmap, close, drawImage, convertToBlob } = canvasFixture(first);
    await expect(generateBeatmapThumbnail(image)).resolves.toEqual({ filename: '.hsb-thumb.jpg', blob: image });
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 180, 135);
    expect(convertToBlob).toHaveBeenNthCalledWith(1, { type: 'image/webp', quality: 0.8 });
    expect(convertToBlob).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'image/jpeg' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns null for unavailable or failed decoding and oversized fallback', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    await expect(generateBeatmapThumbnail(image)).resolves.toBeNull();
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('broken image')));
    await expect(generateBeatmapThumbnail(image)).resolves.toBeNull();
    canvasFixture(new Blob(), new Blob([new Uint8Array(256 * 1024 + 1)], { type: 'image/jpeg' }));
    await expect(generateBeatmapThumbnail(image)).resolves.toBeNull();
  });

  it('discards old in-flight results and keeps the replacement load deduplicated after revokeAll', async () => {
    const create = vi.spyOn(URL, 'createObjectURL');
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const cache = new CloudThumbnailCache();
    const old = pendingBlob();
    const fresh = pendingBlob();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const before = cache.getOrLoad(1, 'same', fetcher);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledOnce();
    cache.revokeAll();
    const after = cache.getOrLoad(1, 'same', fetcher);
    old.resolve(image);
    await expect(before).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
    const follower = cache.getOrLoad(1, 'same', fetcher);
    fresh.resolve(image);
    const current = await after;
    expect(await follower).toBe(current);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(cache.get(2, 'same')).toBeNull();
    expect(await cache.getOrLoad(2, 'same', async () => image)).not.toBe(current);
    cache.revokeAll();
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('retries a synchronous fetch failure and never caches a blob that cannot decode', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValueOnce(new Error('broken')).mockResolvedValue({ close: vi.fn() }));
    const cache = new CloudThumbnailCache();
    const fetcher = vi.fn().mockImplementationOnce(() => { throw new Error('fetch failed'); }).mockResolvedValue(image);
    await expect(cache.getOrLoad(1, 'sha', fetcher)).resolves.toBeNull();
    await expect(cache.getOrLoad(1, 'sha', fetcher)).resolves.toBeNull();
    expect(cache.get(1, 'sha')).toBeNull();
    await expect(cache.getOrLoad(1, 'sha', fetcher)).resolves.toMatch(/^blob:/);
    cache.revokeAll();
  });

  it('caps even a custom capacity at 80 and evicts the least recently used URL', async () => {
    const cache = new CloudThumbnailCache(100);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    for (let i = 0; i < 80; i++) await cache.getOrLoad(1, String(i), async () => image);
    expect(cache.get(1, '0')).toBeTruthy();
    const oldest = cache.get(1, '1');
    for (let i = 2; i < 80; i++) cache.get(1, String(i));
    await cache.getOrLoad(1, '80', async () => image);
    expect(cache.get(1, '0')).toBeNull();
    expect(cache.get(1, '1')).toBe(oldest);
    expect(revoke).toHaveBeenCalledOnce();
    cache.revokeAll();
  });
});
